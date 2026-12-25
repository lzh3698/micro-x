/**
 * tests/annotation_tools.mjs — EXT-B-01 / ACC-12：标注一致性统计工具回归（纯 Node，合成夹具）
 *
 * 覆盖（第七十三批）：
 *  - normalizeAnnotationLabel / interpretKappa / cohenKappa：中英标注归一化、无效标注丢弃、
 *    完全一致 κ=1、2×2 表 κ=0.5、单一类别（pe=1）保护、空/单条样本、解释区间分级；
 *  - bootstrapKappaCI：确定性、区间有限且有序、n<2 返回 available=false、重采样数钳制；
 *  - fleissKappa：3 人 4 条手工可算示例（P_bar=0.6667, P_e=0.5, κ=0.3333）、不完整条目排除计数、
 *    标注者<2/完整条目<2 不可用保护、2 人边际对称时与 Cohen κ 一致；
 *  - summarizeAgreement：3 标注者（两两 κ+CI、Fleiss、共识/并列、小样本提示、κ 悖论疑似提示、无准确率声明）；
 *  - CLI：中/英文 CSV（含 Event ID / Annotation 英文表头、分号分隔、BOM）、JSON 评估集/数组/映射、
 *    2 人旧顶层字段兼容、3 人混合输入、--out 与 stdout 一致、参数/文件/格式错误退出 2、共同标注不足退出 1、--help 退出 0。
 * 说明：合成夹具只验证统计工具链，不代表真实标注一致性或识别准确率结论。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANNOTATION_AGREEMENT_DEFAULTS,
  normalizeAnnotationLabel,
  interpretKappa,
  cohenKappa,
  bootstrapKappaCI,
  fleissKappa,
  summarizeAgreement,
} from '../assets/js/annotation-agreement.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'annotation_agreement.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-agree-'));

// 2 人 9 条：5 条都真、2 条都假、1 条 A真B假、1 条 A假B真 → po=7/9, pe=5/9, κ=0.5
const pair9 = [
  ['true', 'true'], ['true', 'true'], ['true', 'true'], ['true', 'true'], ['true', 'true'],
  ['false', 'false'], ['false', 'false'], ['true', 'false'], ['false', 'true'],
];

try {
  // 1) 归一化、解释区间与 Cohen κ
  try {
    const normOk = normalizeAnnotationLabel('真') === 'true' && normalizeAnnotationLabel('TRUE') === 'true'
      && normalizeAnnotationLabel(' 假 ') === 'false' && normalizeAnnotationLabel('不确定') === 'unsure'
      && normalizeAnnotationLabel('Uncertain') === 'unsure' && normalizeAnnotationLabel('是') === 'true'
      && normalizeAnnotationLabel('否') === 'false' && normalizeAnnotationLabel('?') === 'unsure'
      && normalizeAnnotationLabel('maybe') === '' && normalizeAnnotationLabel(null) === '' && normalizeAnnotationLabel('') === '';
    const interpOk = interpretKappa(-0.1) === '差（<0）' && interpretKappa(0.1) === '轻微（0–0.2）'
      && interpretKappa(0.3) === '一般（0.2–0.4）' && interpretKappa(0.5) === '中等（0.4–0.6）'
      && interpretKappa(0.7) === '较强（0.6–0.8）' && interpretKappa(0.85) === '很强（0.8–1）'
      && interpretKappa(NaN) === '无法计算（无有效标注）';
    const k1 = cohenKappa(pair9);
    const kPerfect = cohenKappa([['true', 'true'], ['false', 'false'], ['不确定', 'unsure']]);
    const kSame = cohenKappa([['true', 'true'], ['true', 'true'], ['true', 'true']]); // pe=1 → κ=1
    const kEmpty = cohenKappa([]);
    const kOne = cohenKappa([['true', 'true']]);
    const kInvalid = cohenKappa([['maybe', 'true'], ['true', 'true'], ['?', '不确定'], ['false', 'no']]);
    const kObj = cohenKappa(pair9.map(([a, b]) => ({ a, b })));
    const ok = ANNOTATION_AGREEMENT_DEFAULTS.bootstrap === 300 && ANNOTATION_AGREEMENT_DEFAULTS.alpha === 0.05
      && ANNOTATION_AGREEMENT_DEFAULTS.seed === 42 && ANNOTATION_AGREEMENT_DEFAULTS.minCommonItems === 20
      && JSON.stringify(ANNOTATION_AGREEMENT_DEFAULTS.categories) === JSON.stringify(['true', 'false', 'unsure'])
      && normOk && interpOk
      && k1.available === true && k1.n === 9 && k1.observedAgreement === Number((7 / 9).toFixed(3)) && k1.expectedAgreement === 0.556
      && k1.cohensKappa === 0.5 && k1.interpretation === '中等（0.4–0.6）'
      && k1.countsA.true === 6 && k1.countsA.false === 3 && k1.countsA.unsure === 0
      && k1.countsB.true === 6 && k1.countsB.false === 3
      && kPerfect.cohensKappa === 1 && kPerfect.n === 3 && kPerfect.interpretation === '很强（0.8–1）'
      && kSame.cohensKappa === 1 && kSame.observedAgreement === 1 && kSame.expectedAgreement === 1
      && kEmpty.available === false && kEmpty.n === 0 && kEmpty.cohensKappa === null && kEmpty.observedAgreement === 0
      && kOne.available === true && kOne.n === 1 && kOne.cohensKappa === 1 && kOne.observedAgreement === 1 && kOne.expectedAgreement === 1
      && kInvalid.n === 3 && kInvalid.countsA.unsure === 1 && kInvalid.countsB.unsure === 1
      && kObj.cohensKappa === 0.5 && /^[0-9.]+$/.test(String(k1.observedAgreement));
    if (!ok) throw new Error(JSON.stringify({ normOk, interpOk, k1, kPerfect, kSame, kEmpty, kOne, kInvalid }));
    check('归一化与 Cohen κ：中英标注/非法值丢弃、9 条 2×2 样例 κ=0.5（po=0.778, pe=0.556）、完全一致 κ=1、单一类别 pe=1 保护、空/单条与对象对输入', true);
  } catch (err) {
    check('归一化与 Cohen κ：中英标注/非法值丢弃、9 条 2×2 样例 κ=0.5（po=0.778, pe=0.556）、完全一致 κ=1、单一类别 pe=1 保护、空/单条与对象对输入', false, String(err.message || err));
  }

  // 2) bootstrap CI
  try {
    const c1 = bootstrapKappaCI(pair9, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const c2 = bootstrapKappaCI(pair9, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const cOther = bootstrapKappaCI(pair9, { bootstrap: 120, seed: 99, alpha: 0.05 });
    const cTiny = bootstrapKappaCI([['true', 'true']], { bootstrap: 120, seed: 11 });
    const cEmpty = bootstrapKappaCI([], {});
    const cClamped = bootstrapKappaCI(pair9, { bootstrap: 5, seed: 11 });
    const cAlpha = bootstrapKappaCI(pair9, { bootstrap: 80, seed: 11, alpha: 0.1 });
    const ok = c1.available === true && c1.n === 9 && c1.resamples === 120 && c1.seed === 11 && c1.alpha === 0.05 && c1.ciPercent === 95
      && c1.cohensKappa === 0.5 && c1.validResamples === 120 && c1.exploratoryOnly === true
      && Number.isFinite(c1.ciLow) && Number.isFinite(c1.ciHigh) && c1.ciLow <= c1.ciHigh
      && c1.ciLow >= -1 && c1.ciHigh <= 1
      && c1.ciLow === c2.ciLow && c1.ciHigh === c2.ciHigh && c1.cohensKappa === c2.cohensKappa
      && cOther.available === true && cOther.ciLow <= cOther.ciHigh
      && cTiny.available === false && cTiny.ciLow === null && cTiny.ciHigh === null && cTiny.resamples === 0 && cTiny.n === 1
      && cEmpty.available === false && cEmpty.ciLow === null && cEmpty.n === 0 && cEmpty.cohensKappa === null
      && cClamped.resamples === 10 && cClamped.available === true && cClamped.validResamples === 10
      && cAlpha.alpha === 0.1 && cAlpha.ciPercent === 90 && cAlpha.ciLow <= cAlpha.ciHigh
      && /描述性/.test(c1.note);
    if (!ok) throw new Error(JSON.stringify({ c1, cTiny, cEmpty, cClamped, cAlpha }));
    check('bootstrapKappaCI：条目级百分位 CI 有限且有序（[-1,1]）、同种子确定可复现、n<2/空输入 available=false、重采样数 10 下限钳制、alpha 可配', true);
  } catch (err) {
    check('bootstrapKappaCI：条目级百分位 CI 有限且有序（[-1,1]）、同种子确定可复现、n<2/空输入 available=false、重采样数 10 下限钳制、alpha 可配', false, String(err.message || err));
  }

  // 3) Fleiss κ：3 人 4 条手工可算示例
  try {
    const items = [['true', 'true', 'true'], ['true', 'true', 'false'], ['false', 'false', 'false'], ['true', 'false', 'false']];
    const f = fleissKappa(items);
    const withIncomplete = fleissKappa([...items, ['true', 'false'], [], ['unsure', 'unsure']]);
    const tooFewRaters = fleissKappa([['true'], ['false']]);
    const tooFewItems = fleissKappa([['true', 'true', 'false']]);
    const twoRaterSymmetric = fleissKappa(pair9.map(([a, b]) => [a, b]));
    const coh = cohenKappa(pair9);
    const fuzzy = fleissKappa([['真', 'TRUE', 'true'], ['假', 'false', '否'], ['真', '真', 'false'], ['假', '假', 'no'], ['maybe', 'true', 'true']]);
    const ok = f.available === true && f.items === 4 && f.raters === 3 && f.excludedIncomplete === 0
      && f.categories.join(',') === 'true,false,unsure'
      && f.observedAgreement === 0.667 && f.expectedAgreement === 0.5 && f.fleissKappa === 0.333
      && f.interpretation === '一般（0.2–0.4）'
      && f.categoryProportions.true === 0.5 && f.categoryProportions.false === 0.5 && f.categoryProportions.unsure === 0
      && withIncomplete.available === true && withIncomplete.items === 4 && withIncomplete.excludedIncomplete === 3
      && withIncomplete.fleissKappa === 0.333 && withIncomplete.raters === 3
      && tooFewRaters.available === false && tooFewRaters.reason === 'insufficient-raters' && tooFewRaters.raters === 1
      && tooFewItems.available === false && tooFewItems.reason === 'insufficient-complete-items' && tooFewItems.items === 1
      && twoRaterSymmetric.available === true && twoRaterSymmetric.items === 9 && twoRaterSymmetric.raters === 2
      && twoRaterSymmetric.fleissKappa === coh.cohensKappa
      && fuzzy.items === 4 && fuzzy.raters === 3 && fuzzy.excludedIncomplete === 1 && fuzzy.fleissKappa === 0.657
      && fuzzy.observedAgreement === 0.833 && fuzzy.expectedAgreement === 0.514
      && /不完整条目已排除/.test(f.note);
    if (!ok) throw new Error(JSON.stringify({ f, withIncomplete, tooFewRaters, tooFewItems, twoRaterSymmetric, coh }));
    check('Fleiss κ：3 人 4 条示例 P_bar=0.667/P_e=0.5/κ=0.333 与各类别占比正确；不完整/空/无效条目排除计数；标注者<2 与完整条目<2 不可用；2 人边际对称时与 Cohen κ 一致', true);
  } catch (err) {
    check('Fleiss κ：3 人 4 条示例 P_bar=0.667/P_e=0.5/κ=0.333 与各类别占比正确；不完整/空/无效条目排除计数；标注者<2 与完整条目<2 不可用；2 人边际对称时与 Cohen κ 一致', false, String(err.message || err));
  }

  // 4) summarizeAgreement：3 标注者两两 κ+CI、Fleiss、共识、小样本与 κ 悖论提示
  try {
    const labelsA = {}; const labelsB = {}; const labelsC = {};
    // 8 条：A/B 完全一致；C 在其中 2 条相反；1 条三方各不相同（并列）
    const plan = [
      ['true', 'true', 'true'], ['true', 'true', 'false'], ['false', 'false', 'false'], ['false', 'false', 'false'],
      ['true', 'true', 'true'], ['true', 'true', 'true'], ['false', 'false', 'unsure'], ['true', 'false', 'unsure'],
    ];
    plan.forEach(([a, b, c], i) => { labelsA[`e${i + 1}`] = a; labelsB[`e${i + 1}`] = b; labelsC[`e${i + 1}`] = c; });
    labelsA.e9 = 'true'; labelsA.e10 = 'true'; // 仅 A 标注，不进入两两共同/≥2 人
    const rep = summarizeAgreement([
      { id: 'A', labels: { ...labelsA, e11: 'maybe' } },
      { id: 'B', labels: labelsB },
      { id: 'C', labels: labelsC },
    ], { bootstrap: 80, permutations: 0, seed: 7, minCommonItems: 20 });
    const rep2 = summarizeAgreement([
      { id: 'A', labels: { ...labelsA, e11: 'maybe' } },
      { id: 'B', labels: labelsB },
      { id: 'C', labels: labelsC },
    ], { bootstrap: 80, seed: 7, minCommonItems: 20 });
    const byPair = Object.fromEntries(rep.pairwise.map((p) => [`${p.raterA}-${p.raterB}`, p]));
    const ab = byPair['A-B'] || {};
    const okBase = rep.schema === 'microx-annotation-agreement' && rep.version === 1 && rep.raterCount === 3
      && rep.raters.length === 3 && rep.raters.find((r) => r.id === 'A').items === 10
      && rep.raters.find((r) => r.id === 'A').droppedInvalid === 1
      && rep.pairwise.length === 3 && ab.n === 8 && ab.cohensKappa === 0.75 && ab.observedAgreement === 0.875 && ab.expectedAgreement === 0.5 && ab.ci.available === true
      && rep.items.union === 10 && rep.items.complete === 8 && rep.items.incomplete === 2 && rep.items.ratedByAtLeastTwo === 8 && rep.items.ratedByFewerThanTwo === 2
      && rep.fleiss.available === true && rep.fleiss.items === 8 && rep.fleiss.raters === 3
      && rep.fleiss.fleissKappa === 0.488 && rep.consensus.items === 8 && rep.consensus.tie === 1 && rep.consensus.majority === 7
      && rep.consensus.unanimous === 5 && rep.consensus.distribution.true === 4 && rep.consensus.distribution.false === 3
      && rep.consensus.unanimousFraction === Number((5 / 8).toFixed(3))
      && rep.warnings.some((w) => w.type === 'small-common-items' && w.minN === 8 && w.threshold === 20)
      && rep.warnings.some((w) => w.type === 'consensus-ties' && w.items === 1)
      && !rep.warnings.some((w) => w.type === 'fleiss-unavailable')
      && rep.noAccuracyClaim === true && /不是微表情\/情绪识别准确率/.test(rep.caveat) && /ACC-02/.test(rep.caveat)
      && rep.config.bootstrap === 80 && rep.config.seed === 7 && rep.config.alpha === 0.05
      && JSON.stringify(rep.pairwise) === JSON.stringify(rep2.pairwise) && JSON.stringify(rep.fleiss) === JSON.stringify(rep2.fleiss);
    // κ 悖论疑似 + Fleiss 不可用（完整条目 <2）+ 并列
    const paradox = summarizeAgreement([
      { id: 'A', labels: { a1: 'true', a2: 'true', a3: 'true', a4: 'true', a5: 'true', a6: 'true', a7: 'true', a8: 'true', a9: 'true', a10: 'true' } },
      { id: 'B', labels: { a1: 'true', a2: 'true', a3: 'true', a4: 'true', a5: 'true', a6: 'true', a7: 'true', a8: 'true', a9: 'true', a10: 'false' } },
    ], { bootstrap: 60, seed: 1 });
    const p0 = paradox.pairwise[0];
    const paradoxOk = p0.n === 10 && p0.observedAgreement === 0.9 && p0.expectedAgreement === 0.9 && p0.cohensKappa === 0
      && paradox.warnings.some((w) => w.type === 'kappa-paradox-suspected' && w.raters.join(',') === 'A–B')
      && paradox.warnings.some((w) => w.type === 'small-common-items')
      && paradox.fleiss.available === true && paradox.fleiss.fleissKappa !== null;
    const sparse = summarizeAgreement([
      { id: 'A', labels: { e1: 'true', e2: 'false', e3: 'true' } },
      { id: 'B', labels: { e1: 'true', e2: 'true' } },
      { id: 'C', labels: { e3: 'false' } },
    ], { bootstrap: 40, seed: 1, minCommonItems: 2 });
    // 所有 3 个条目各有 2 人标注 → Fleiss 以 r=2 完整条目可用；一致 1、并列 2
    const sparseOk = sparse.items.ratedByAtLeastTwo === 3 && sparse.items.complete === 0 && sparse.items.incomplete === 3
      && sparse.fleiss.available === true && sparse.fleiss.items === 3 && sparse.fleiss.raters === 2 && sparse.fleiss.fleissKappa === -0.5
      && sparse.consensus.tie === 2 && sparse.consensus.majority === 1 && sparse.consensus.unanimous === 1
      && sparse.warnings.some((w) => w.type === 'consensus-ties' && w.items === 2)
      && !sparse.warnings.some((w) => w.type === 'fleiss-unavailable')
      && sparse.pairwise.some((p) => p.raterA === 'A' && p.raterB === 'B' && p.n === 2)
      && sparse.pairwise.some((p) => p.raterA === 'A' && p.raterB === 'C' && p.n === 1 && p.ci.available === false);
    // 只有 1 条被 3 人完整标注、其余被 2 人标注 → r=3 完整条目不足 → Fleiss 不可用并给出提示
    const unavailable = summarizeAgreement([
      { id: 'A', labels: { e1: 'true', e2: 'true', e3: 'false' } },
      { id: 'B', labels: { e1: 'true', e2: 'false' } },
      { id: 'C', labels: { e1: 'false', e3: 'true' } },
    ], { bootstrap: 40, seed: 1, minCommonItems: 2 });
    const unavailableOk = unavailable.items.ratedByAtLeastTwo === 3 && unavailable.items.complete === 1 && unavailable.items.incomplete === 2
      && unavailable.fleiss.available === false && unavailable.fleiss.reason === 'insufficient-complete-items'
      && unavailable.fleiss.items === 1 && unavailable.fleiss.excludedIncomplete === 2 && unavailable.fleiss.raters === 3
      && unavailable.warnings.some((w) => w.type === 'fleiss-unavailable' && w.reason === 'insufficient-complete-items' && w.items === 1);
    if (!okBase || !paradoxOk || !sparseOk || !unavailableOk) throw new Error(JSON.stringify({ okBase, paradoxOk, sparseOk, unavailableOk, rep: { fleiss: rep.fleiss, consensus: rep.consensus, warnings: rep.warnings, pairwise: rep.pairwise.map((p) => ({ ab: `${p.raterA}-${p.raterB}`, n: p.n, k: p.cohensKappa, ci: p.ci })) }, paradox: { p0, warnings: paradox.warnings }, sparse: { items: sparse.items, fleiss: sparse.fleiss, consensus: sparse.consensus, warnings: sparse.warnings }, unavailable: { items: unavailable.items, fleiss: unavailable.fleiss, warnings: unavailable.warnings } }));
    check('summarizeAgreement：3 人两两 κ+CI 与 Fleiss 汇总、共识/并列/一致性计数、仅 1 人标注条目不参与、小样本提示、κ 悖论疑似提示（po=0.9/pe=0.9/κ=0）、Fleiss 不可用提示、无准确率声明、同种子可复现', true);
  } catch (err) {
    check('summarizeAgreement：3 人两两 κ+CI 与 Fleiss 汇总、共识/并列/一致性计数、仅 1 人标注条目不参与、小样本提示、κ 悖论疑似提示（po=0.9/pe=0.9/κ=0）、Fleiss 不可用提示、无准确率声明、同种子可复现', false, String(err.message || err));
  }

  // 5) CLI：CSV（中文表头 + 英文 Event ID/Annotation 表头 + 分号 + BOM + 别名值）与 --out 一致
  const rows = pair9.map(([a, b], i) => ({ id: `e${i + 1}`, a, b }));
  const zhA = path.join(tmp, '标注员A.csv');
  const zhB = path.join(tmp, '标注员B.csv');
  const toZh = (v) => ({ true: '真', false: '假', unsure: '不确定' }[v]);
  fs.writeFileSync(zhA, '\uFEFF事件ID,时间(秒),标注,备注\r\n' + rows.map((r) => `"${r.id}","1.0","${toZh(r.a)}",""`).join('\r\n') + '\r\n', 'utf8');
  fs.writeFileSync(zhB, '事件ID,时间(秒),标注,备注\r\n' + rows.map((r) => `"${r.id}","1.0","${toZh(r.b)}","备注,带逗号"`).join('\r\n') + '\r\n', 'utf8');
  const enA = path.join(tmp, 'raterA.csv');
  const enB = path.join(tmp, 'raterB.csv');
  fs.writeFileSync(enA, 'Event ID;Annotation;Note\n' + rows.map((r, i) => `${r.id};${r.a === 'true' ? 'yes' : 'no'};n${i}`).join('\n') + '\n', 'utf8');
  fs.writeFileSync(enB, 'id;label\n' + rows.map((r) => `${r.id};${r.b.toUpperCase()}`).join('\n') + '\n', 'utf8');

  // 6) CLI：JSON 评估集/数组/映射，3 人混合（独立子目录避免与双人 CSV 夹具同名覆盖）
  // 8 条与纯函数 plan 相同，A 另有未标注/仅备注/无效/伪迹事件
  const threeDir = path.join(tmp, 'three');
  fs.mkdirSync(threeDir, { recursive: true });
  const plan = [
    ['true', 'true', 'true'], ['true', 'true', 'false'], ['false', 'false', 'false'], ['false', 'false', 'false'],
    ['true', 'true', 'true'], ['true', 'true', 'true'], ['false', 'false', 'unsure'], ['true', 'false', 'unsure'],
  ];
  const jsonA = path.join(threeDir, 'raterA-set.json');
  const csvB = path.join(threeDir, 'raterB.csv');
  const mapC = path.join(threeDir, 'raterC-map.json');
  const eventsA = plan.map(([a], i) => ({ id: i + 1, startSec: 1, au: ['AU4'], annotation: { label: a === 'true' ? '真' : a === 'false' ? '假' : '不确定', note: '' }, artifact: null }));
  eventsA.push({ id: 99, annotation: { label: null, note: '仅备注' } });
  eventsA.push({ id: 100, annotation: { label: 'maybe' } });
  eventsA.push({ id: 101, annotation: { label: 'true' }, artifact: 'blink' });
  fs.writeFileSync(jsonA, JSON.stringify({ app: 'MICRO-X', exportVersion: 1, events: eventsA }, null, 2), 'utf8');
  fs.writeFileSync(csvB, '事件ID,标注\n' + plan.map(([, b], i) => `${i + 1},${toZh(b)}`).join('\n') + '\n', 'utf8');
  fs.writeFileSync(mapC, JSON.stringify({ '1': 'true', '2': 'false', '3': 'false', '4': 'false', '5': 'true', '6': 'true', '7': 'unsure', '8': 'unsure', '9': 'true' }), 'utf8');
  // JSON 数组输入与标签映射（e1..e9 对齐）用于双人 JSON 格式回归
  const arrA = path.join(tmp, 'rater-arr.json');
  const mapB = path.join(tmp, 'rater-map.json');
  const arrEvents = pair9.map(([a], i) => ({ id: `e${i + 1}`, label: a, annotation: { label: a } }));
  fs.writeFileSync(arrA, JSON.stringify(arrEvents), 'utf8');
  fs.writeFileSync(mapB, JSON.stringify({ labels: { e1: 'true', e2: 'true', e3: 'true', e4: 'true', e5: 'true', e6: 'false', e7: 'false', e8: 'false', e9: 'true' } }), 'utf8');

  try {
    const outFile = path.join(tmp, 'agreement-report.json');
    const rZh = run([zhA, zhB, '--bootstrap', '100', '--seed', '5', '--out', outFile]);
    if (rZh.status !== 0) throw new Error(`中文 CSV 退出码=${rZh.status} stderr=${rZh.stderr}`);
    const dZh = JSON.parse(rZh.stdout);
    const fromFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const rEn = run([enA, enB, '--bootstrap', '100', '--seed', '5']);
    if (rEn.status !== 0) throw new Error(`英文 CSV 退出码=${rEn.status} stderr=${rEn.stderr}`);
    const dEn = JSON.parse(rEn.stdout);
    const rArr = run([arrA, mapB, '--bootstrap', '100', '--seed', '5']);
    if (rArr.status !== 0) throw new Error(`JSON 数组/映射退出码=${rArr.status} stderr=${rArr.stderr}`);
    const dArr = JSON.parse(rArr.stdout);
    const sameCore = [dZh, dEn, dArr].every((d) => d.schema === 'microx-annotation-agreement' && d.n === 9 && d.cohensKappa === 0.5
      && d.observedAgreement === 0.778 && d.expectedAgreement === 0.556 && d.interpretation === '中等（0.4–0.6）'
      && d.raterCount === 2 && d.pairwise.length === 1 && d.fleiss.available === true && d.fleiss.fleissKappa === 0.5
      && d.ci95.available === true && d.ci95.resamples === 100 && d.ci95.ciLow <= 0.5 && d.ci95.ciHigh >= 0.5
      && d.countsA.true === 6 && d.countsB.false === 3 && d.source.raters.length === 2
      && d.warnings.some((w) => w.type === 'small-common-items') && d.noAccuracyClaim === true
      && d.comparison === undefined);
    const ok = sameCore
      && dZh.source.raters[0].format === 'csv' && dZh.source.raters[0].id === '标注员A' && dZh.source.raters[1].id === '标注员B'
      && dEn.source.raters[0].format === 'csv' && dEn.source.raters[0].id === 'raterA' && dEn.source.raters[1].id === 'raterB'
      && dArr.source.raters[0].format === 'json-array' && dArr.source.raters[1].format === 'json-labels-map'
      && fromFile.schema === dZh.schema && fromFile.cohensKappa === dZh.cohensKappa && fromFile.n === dZh.n
      && fromFile.ci95.resamples === dZh.ci95.resamples && fromFile.source.raters[0].file === '标注员A.csv'
      && /标注一致性：2 名标注者/.test(rZh.stderr) && /κ=0\.5/.test(rZh.stderr) && /Fleiss κ=0\.5/.test(rZh.stderr) && /仅描述性/.test(rZh.stderr);
    if (!ok) throw new Error(JSON.stringify({ sameCore, dZh: { src: dZh.source, ci: dZh.ci95, fl: dZh.fleiss, w: dZh.warnings }, dEnSrc: dEn.source, dArrSrc: dArr.source, stderr: rZh.stderr }));
    check('CLI 双人 CSV/JSON：中文表头、英文 Event ID+Annotation（分号/yes-no）、JSON 数组/映射均可读；9 条样例 κ=0.5、旧顶层字段与 ci95 兼容、Fleiss=0.5、小样本提示；--out 写出同一报告、stderr 摘要', true);
  } catch (err) {
    check('CLI 双人 CSV/JSON：中文表头、英文 Event ID+Annotation（分号/yes-no）、JSON 数组/映射均可读；9 条样例 κ=0.5、旧顶层字段与 ci95 兼容、Fleiss=0.5、小样本提示；--out 写出同一报告、stderr 摘要', false, String(err.message || err));
  }

  // 6) CLI：3 人混合输入（JSON 评估集 + CSV + 映射）
  try {
    const r = run([jsonA, csvB, mapC, '--bootstrap', '80', '--seed', '7', '--out', path.join(tmp, 'agree3.json')]);
    if (r.status !== 0) throw new Error(`3 人退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const r2 = run([jsonA, csvB, mapC, '--bootstrap', '80', '--seed', '7']);
    const d2 = JSON.parse(r2.stdout);
    const byPair = Object.fromEntries(d.pairwise.map((p) => [`${p.raterA}-${p.raterB}`, p]));
    const ok = d.schema === 'microx-annotation-agreement' && d.raterCount === 3 && d.pairwise.length === 3
      && d.source.raters.find((x) => x.id === 'raterA-set').format === 'json-annotation-set'
      && d.source.raters.find((x) => x.id === 'raterA-set').items === 8 && d.source.raters.find((x) => x.id === 'raterA-set').invalidLabels === 1
      && d.source.raters.find((x) => x.id === 'raterB').format === 'csv'
      && d.source.raters.find((x) => x.id === 'raterC-map').format === 'json-map' && d.source.raters.find((x) => x.id === 'raterC-map').items === 9
      && byPair['raterA-set-raterB'] && byPair['raterA-set-raterB'].n === 8 && byPair['raterA-set-raterB'].cohensKappa === 0.75
      && byPair['raterA-set-raterC-map'] && byPair['raterA-set-raterC-map'].n === 8 && byPair['raterA-set-raterC-map'].cohensKappa === 0.4
      && byPair['raterB-raterC-map'] && byPair['raterB-raterC-map'].n === 8
      && d.items.union === 9 && d.items.complete === 8 && d.items.incomplete === 1 && d.items.ratedByAtLeastTwo === 8
      && d.fleiss.available === true && d.fleiss.items === 8 && d.fleiss.raters === 3 && d.fleiss.excludedIncomplete === 0 && d.fleiss.fleissKappa === 0.488
      && d.consensus.tie === 1 && d.consensus.majority === 7 && d.consensus.unanimous === 5 && d.warnings.some((w) => w.type === 'consensus-ties')
      && !('cohensKappa' in d) && !('n' in d)
      && JSON.stringify(d.pairwise) === JSON.stringify(d2.pairwise) && JSON.stringify(d.fleiss) === JSON.stringify(d2.fleiss)
      && JSON.stringify(d.items) === JSON.stringify(d2.items) && JSON.stringify(d.consensus) === JSON.stringify(d2.consensus)
      && JSON.stringify(d.source) === JSON.stringify(d2.source) && JSON.stringify(d.warnings) === JSON.stringify(d2.warnings)
      && /标注一致性：3 名标注者/.test(r.stderr);
    if (!ok) throw new Error(JSON.stringify({ pair: d.pairwise.map((p) => ({ pair: `${p.raterA}-${p.raterB}`, n: p.n, k: p.cohensKappa })), items: d.items, fleiss: d.fleiss, consensus: d.consensus, warnings: d.warnings, src: d.source }));
    check('CLI 三人混合输入（JSON 评估集跳过无标注/无效/伪迹事件、CSV、JSON 映射）：两两 κ+CI 与 Fleiss 汇总、共识/并列、`cohensKappa`/`n` 不再顶层输出、同参数可复现', true);
  } catch (err) {
    check('CLI 三人混合输入（JSON 评估集跳过无标注/无效/伪迹事件、CSV、JSON 映射）：两两 κ+CI 与 Fleiss 汇总、共识/并列、`cohensKappa`/`n` 不再顶层输出、同参数可复现', false, String(err.message || err));
  }

  // 7) CLI 参数/文件/格式错误与 --help
  try {
    const bad = [];
    const expect = (label, args, status, re) => {
      const r = run(args);
      if (r.status !== status || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 180) });
    };
    const badCsv = path.join(tmp, 'bad-cols.csv');
    fs.writeFileSync(badCsv, 'foo,bar\n1,2\n', 'utf8');
    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{bad json', 'utf8');
    const policyCsvA = path.join(tmp, 'onlyA.csv');
    const policyCsvB = path.join(tmp, 'onlyB.csv');
    fs.writeFileSync(policyCsvA, '事件ID,标注\ne1,真\n', 'utf8');
    fs.writeFileSync(policyCsvB, '事件ID,标注\ne2,假\n', 'utf8');
    const emptyCsv = path.join(tmp, 'empty.csv');
    fs.writeFileSync(emptyCsv, '', 'utf8');
    expect('无参数', [], 2, /用法/);
    expect('仅 1 个标注者', [zhA], 2, /至少需要两位标注者/);
    expect('未知参数', [zhA, zhB, '--nope'], 2, /未知参数 --nope/);
    expect('--out 缺值', [zhA, zhB, '--out'], 2, /--out 需要参数值/);
    expect('--bootstrap 缺值', [zhA, zhB, '--bootstrap'], 2, /--bootstrap 需要参数值/);
    expect('--alpha 缺值', [zhA, zhB, '--alpha'], 2, /--alpha 需要参数值/);
    expect('--seed 缺值', [zhA, zhB, '--seed'], 2, /--seed 需要参数值/);
    expect('--bootstrap 低于下限', [zhA, zhB, '--bootstrap', '5'], 2, /--bootstrap 需要在 10–2000 之间/);
    expect('--bootstrap 超过上限', [zhA, zhB, '--bootstrap', '5000'], 2, /--bootstrap 需要在 10–2000 之间/);
    expect('--bootstrap 小数', [zhA, zhB, '--bootstrap', '20.5'], 2, /--bootstrap 需要在 10–2000 之间/);
    expect('--alpha=0', [zhA, zhB, '--alpha', '0'], 2, /--alpha 需要 \(0,1\)/);
    expect('--alpha=1', [zhA, zhB, '--alpha', '1'], 2, /--alpha 需要 \(0,1\)/);
    expect('--seed 负数', [zhA, zhB, '--seed', '-1'], 2, /--seed 需要在 0–4294967295/);
    expect('--seed 小数', [zhA, zhB, '--seed', '1.5'], 2, /--seed 需要在 0–4294967295/);
    expect('文件不存在', [zhA, path.join(tmp, 'missing.csv')], 2, /无法读取标注文件/);
    expect('CSV 缺列', [badCsv, zhB], 2, /需要包含 事件ID\/Event ID\/id 与 标注\/label\/Annotation 列/);
    expect('CSV 为空', [emptyCsv, zhB], 2, /无法解析标注文件/);
    expect('坏 JSON', [badJson, zhB], 2, /无法解析标注文件/);
    expect('无共同标注（<2）', [policyCsvA, policyCsvB], 1, /有效共同标注不足（<2）/);
    const help = run(['--help']);
    const helpOk = help.status === 0 && /用法/.test(help.stdout || '') && /--bootstrap/.test(help.stdout || '') && /--alpha/.test(help.stdout || '') && /--seed/.test(help.stdout || '') && /--out/.test(help.stdout || '');
    if (bad.length || !helpOk) throw new Error(JSON.stringify({ bad, helpOk, help: { status: help.status, out: (help.stdout || '').slice(0, 120) } }));
    check('CLI 参数与错误处理：无参数/仅 1 人/未知参数/4 个选项缺值/越界/非整数/文件不存在/CSV 缺列/空 CSV/坏 JSON 均退出 2，无共同标注退出 1 且给出可读原因；--help 退出 0 且列出新选项', true);
  } catch (err) {
    check('CLI 参数与错误处理：无参数/仅 1 人/未知参数/4 个选项缺值/越界/非整数/文件不存在/CSV 缺列/空 CSV/坏 JSON 均退出 2，无共同标注退出 1 且给出可读原因；--help 退出 0 且列出新选项', false, String(err.message || err));
  }

  // 8) 变异基线补测：interpretKappa 区间边界与 bootstrap alpha 回退
  try {
    const k0 = interpretKappa(0);       // 0 属于“轻微（0–0.2）”
    const k02 = interpretKappa(0.2);    // 0.2 属于“一般（0.2–0.4）”
    const k04 = interpretKappa(0.4);    // 0.4 属于“中等（0.4–0.6）”
    const kNeg = interpretKappa(-0.01);
    const k06 = interpretKappa(0.6);
    const k08 = interpretKappa(0.8);
    const kBad = interpretKappa(NaN);
    // 30 条两标注者样本（12 条同真、8 条同假、6 条分歧、4 条同不确定）
    const apPairs = [];
    for (let i = 0; i < 30; i++) apPairs.push(i < 12 ? ['true', 'true'] : i < 20 ? ['false', 'false'] : i < 26 ? ['true', 'false'] : ['unsure', 'unsure']);
    const bk0 = bootstrapKappaCI(apPairs, { bootstrap: 20, alpha: 0 });     // alpha=0 回退默认 0.05
    const bk0b = bootstrapKappaCI(apPairs, { bootstrap: 20, alpha: 0 });    // 确定性可复现
    const bkDef = bootstrapKappaCI(apPairs, { bootstrap: 20 });
    const ok = k0 === '轻微（0–0.2）' && k02 === '一般（0.2–0.4）' && k04 === '中等（0.4–0.6）'
      && kNeg === '差（<0）' && k06 === '较强（0.6–0.8）' && k08 === '很强（0.8–1）' && kBad === '无法计算（无有效标注）'
      && bk0.available === true && bk0.alpha === 0.05 && bk0.ciPercent === 95 && bk0.resamples === 20 && bk0.validResamples === 20
      && bk0.ciLow === 0.517 && bk0.ciHigh === 0.948 && bk0.ciLow <= bk0.cohensKappa && bk0.cohensKappa <= bk0.ciHigh
      && JSON.stringify(bk0) === JSON.stringify(bk0b) && JSON.stringify(bk0) === JSON.stringify(bkDef);
    if (!ok) throw new Error(JSON.stringify({ k0, k02, k04, kNeg, k06, k08, kBad, bk0 }));
    check('interpretKappa 区间边界：0→轻微(0–0.2)、0.2→一般(0.2–0.4)、0.4→中等(0.4–0.6)，负值/0.6/0.8/NaN 分级正确；bootstrapKappaCI 的 alpha=0 回退默认 0.05（ciPercent=95），30 条样例确定性可复现且 CI=[0.517,0.948] 覆盖 κ', true);
  } catch (err) {
    check('interpretKappa 区间边界：0→轻微(0–0.2)、0.2→一般(0.2–0.4)、0.4→中等(0.4–0.6)，负值/0.6/0.8/NaN 分级正确；bootstrapKappaCI 的 alpha=0 回退默认 0.05（ciPercent=95），30 条样例确定性可复现且 CI=[0.517,0.948] 覆盖 κ', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 标注一致性统计工具回归（EXT-B-01 / ACC-12） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
